// The funder's product sheet, beside the form. Every line is the funder's own
// wording and is shown as theirs ("1 West says"). Where two of a funder's sheets
// disagree, BOTH values are printed with their sources — we never pick one.
// Nothing here shows agreement, paper or onboarding state.
import type { FunderId, SheetView } from "@/lib/universalApp";
import { CARD, EYEBROW, Figures, H2, MUTED } from "./ui";

function Row({ label, text }: { label: string; text: string }) {
  if (!text) return null;
  return (
    <div className="grid grid-cols-[minmax(96px,130px)_1fr] gap-x-3 py-1.5">
      <dt className="text-xs font-bold text-gray-600 dark:text-gray-400">{label}</dt>
      <dd className="text-sm text-gray-900 dark:text-gray-100">
        <Figures text={text} />
      </dd>
    </div>
  );
}

function List({ label, items, tone }: { label: string; items: string[]; tone: "good" | "bad" | "plain" }) {
  if (items.length === 0) return null;
  const mark = tone === "good" ? "text-emerald-600 dark:text-emerald-400" : tone === "bad" ? "text-red-600 dark:text-red-400" : "text-gray-400";
  return (
    <div className="mt-3">
      <p className={EYEBROW}>{label}</p>
      <ul className="mt-1 space-y-0.5">
        {items.map((it, i) => (
          <li key={i} className="flex gap-2 text-sm text-gray-900 dark:text-gray-100">
            <span className={`select-none font-bold ${mark}`} aria-hidden>
              {tone === "good" ? "✓" : tone === "bad" ? "✗" : "•"}
            </span>
            <span>
              <Figures text={it} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SheetPanel({
  funders,
  funder,
  sheet,
  productLabel,
  funderLabels,
  onFunder,
}: {
  funders: FunderId[];
  funder: FunderId;
  sheet: SheetView | null;
  productLabel: string;
  funderLabels: Record<FunderId, string>;
  onFunder: (f: FunderId) => void;
}) {
  const who = funderLabels[funder] ?? funder;
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={EYEBROW}>Product sheet</p>
          <h2 className={H2}>{sheet ? sheet.name : `${who} — ${productLabel}`}</h2>
        </div>
        {funders.length > 0 && (
          <div className="inline-flex overflow-hidden rounded-lg border border-gray-300 dark:border-gray-600" role="group" aria-label="Funder">
            {funders.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={f === funder}
                onClick={() => onFunder(f)}
                className={`px-3 py-1.5 text-sm font-semibold ${
                  f === funder
                    ? "bg-ocean-blue text-white"
                    : "bg-white text-gray-800 hover:bg-gray-50 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-700"
                }`}
              >
                {funderLabels[f] ?? f}
              </button>
            ))}
          </div>
        )}
      </div>

      {!sheet ? (
        <p className="mt-3 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-700 dark:border-gray-600 dark:text-gray-300">
          No {who} product sheet is on file for <strong>{productLabel}</strong>. That is a gap in what we hold, not a statement about {who}.
        </p>
      ) : (
        <>
          {sheet.deltasFromBase && sheet.deltasFromBase.length > 0 && (
            <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 dark:border-violet-800 dark:bg-violet-900/20">
              <p className="text-xs font-bold uppercase tracking-wide text-violet-800 dark:text-violet-200">How {who} differs from the base sheet</p>
              <ul className="mt-1 space-y-0.5">
                {sheet.deltasFromBase.map((d, i) => (
                  <li key={i} className="flex gap-2 text-sm text-gray-900 dark:text-gray-100">
                    <span className="select-none font-bold text-violet-600 dark:text-violet-300" aria-hidden>
                      Δ
                    </span>
                    <span>
                      <Figures text={d} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="mt-3 text-sm text-gray-800 dark:text-gray-200">
            <span className="font-semibold">{who} says:</span> <Figures text={sheet.summary} />
          </p>

          {sheet.contested.map((c, i) => (
            <div key={i} className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
              <p className="font-bold">
                {who}'s sheets disagree on {c.field}
              </p>
              <ul className="mt-1 space-y-0.5">
                {c.values.map((v, j) => (
                  <li key={j}>
                    <strong>{v.value}</strong> — {v.source}
                  </li>
                ))}
              </ul>
              {c.note && <p className="mt-1">{c.note}</p>}
            </div>
          ))}

          <List label="Send us this deal for" items={sheet.sendUsFor} tone="good" />
          <List label="Not a fit for" items={sheet.notAFitFor} tone="bad" />

          <dl className="mt-3 divide-y divide-gray-100 border-y border-gray-100 dark:divide-gray-700 dark:border-gray-700">
            <Row label="Minimums to submit" text={sheet.minimumsText} />
            <Row label="Amount per deal" text={sheet.amountText} />
            <Row label="Term" text={sheet.term} />
            <Row label="Repayment" text={sheet.repayment} />
            <Row label="Collateral" text={sheet.collateral} />
            <Row label="Time to fund" text={sheet.timeToFund} />
          </dl>

          <List label="Docs to submit" items={sheet.docs} tone="plain" />

          {sheet.sizing && (
            <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 dark:border-gray-700 dark:bg-gray-900/40">
              <p className={EYEBROW}>{sheet.sizing.title}</p>
              <p className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                <Figures text={sheet.sizing.text} />
              </p>
            </div>
          )}

          {sheet.howToSubmit && (
            <div className="mt-3">
              <p className={EYEBROW}>How to submit</p>
              <p className="mt-1 text-sm text-gray-900 dark:text-gray-100">{sheet.howToSubmit}</p>
            </div>
          )}

          <p className={`mt-3 ${MUTED}`}>Source: {sheet.source}</p>
        </>
      )}
    </section>
  );
}
