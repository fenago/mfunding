// Send → Statements in → Submit → Fund. Send / Submit / Fund come straight from
// stageStatus(); "Statements in" is the months-on-file count against
// STATEMENT_MONTHS_REQUIRED. Clicking a missing field scrolls to it and focuses it.
import type { StageStatus } from "@/lib/universalApp";
import { STAGE_WORD } from "./tokens";
import { CARD, EYEBROW, MUTED, ReadyChip } from "./ui";

const STAGE_HINT: Record<StageStatus["stage"], string> = {
  send: "Application goes to the merchant to sign",
  submit: "File goes to the funder",
  fund: "Funder is ready to pay out",
};

function StageCard({ n, s, onFocusField }: { n: number; s: StageStatus; onFocusField: (key: string) => void }) {
  return (
    <div className={`flex-1 rounded-xl border p-3 ${s.ready ? "border-emerald-300 dark:border-emerald-700" : "border-gray-200 dark:border-gray-700"} bg-white dark:bg-gray-800`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-gray-900 dark:text-white">
          {n}. {STAGE_WORD[s.stage]}
        </p>
        <ReadyChip ready={s.ready} overridden={s.overridden} />
      </div>
      <p className={MUTED}>{STAGE_HINT[s.stage]}</p>

      {s.blockers.length > 0 && (
        <ul className="mt-2 space-y-1">
          {s.blockers.map((b, i) => (
            <li key={i} className="rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
              {b}
            </li>
          ))}
        </ul>
      )}

      {s.missingFields.length > 0 && (
        <details className="mt-2" open={s.missingFields.length <= 8}>
          <summary className={`cursor-pointer ${EYEBROW}`}>Go to a missing field · {s.missingFields.length}</summary>
          <div className="mt-1 flex flex-wrap gap-1">
            {s.missingFields.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => onFocusField(f.key)}
                className="rounded-full border border-gray-300 bg-gray-50 px-2 py-0.5 text-[11px] font-medium text-gray-800 hover:border-ocean-blue hover:text-ocean-blue dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200"
                title="Go to this field"
              >
                {f.label}
              </button>
            ))}
          </div>
        </details>
      )}

      {s.missingDocs.length > 0 && (
        <div className="mt-2">
          <p className={EYEBROW}>Missing documents · {s.missingDocs.length}</p>
          <ul className="mt-1 space-y-0.5">
            {s.missingDocs.map((d) => (
              <li key={d.key} className="text-xs text-gray-800 dark:text-gray-200">
                • {d.label}
              </li>
            ))}
          </ul>
        </div>
      )}

      {s.ready && s.blockers.length === 0 && s.missingFields.length === 0 && s.missingDocs.length === 0 && (
        <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">Nothing missing for this stage.</p>
      )}
    </div>
  );
}

export function StageTracker({
  statuses,
  months,
  monthsRequired,
  onFocusField,
}: {
  statuses: StageStatus[];
  months: number;
  monthsRequired: number;
  onFocusField: (key: string) => void;
}) {
  const by = (st: StageStatus["stage"]) => statuses.find((s) => s.stage === st);
  const send = by("send");
  const submit = by("submit");
  const fund = by("fund");
  const stmtReady = months >= monthsRequired;

  return (
    <section className={`${CARD} bg-gray-50 dark:bg-gray-900/40`}>
      <p className={EYEBROW}>Where this file stands</p>
      <div className="mt-2 flex flex-col gap-3 xl:flex-row">
        {send && <StageCard n={1} s={send} onFocusField={onFocusField} />}
        <div className={`flex-1 rounded-xl border p-3 ${stmtReady ? "border-emerald-300 dark:border-emerald-700" : "border-gray-200 dark:border-gray-700"} bg-white dark:bg-gray-800`}>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-bold text-gray-900 dark:text-white">2. Statements in</p>
            <ReadyChip ready={stmtReady} />
          </div>
          <p className={MUTED}>Business bank statements on file</p>
          <p className="mt-2 text-sm text-gray-900 dark:text-gray-100">
            <strong>{months} months</strong> on file · <strong>{monthsRequired}</strong> required
          </p>
          {!stmtReady && (
            <p className="mt-1 rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
              Hard block — no override. Product Fit cannot run until {monthsRequired} months are in.
            </p>
          )}
        </div>
        {submit && <StageCard n={3} s={submit} onFocusField={onFocusField} />}
        {fund && <StageCard n={4} s={fund} onFocusField={onFocusField} />}
      </div>
    </section>
  );
}
