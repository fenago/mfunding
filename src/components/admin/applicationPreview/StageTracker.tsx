// Qualify → Send → Sign → Submit → Fund. Every card comes straight from
// stageStatus(). Clicking a missing field scrolls to it and focuses it.
//
// Send is ONE action and ONE link: there is no blank / partial / pre-filled
// template to choose. The Send card says how many questions the merchant will be
// asked, worked out from the answers.
import type { ReactNode } from "react";
import type { Stage, StageStatus } from "@/lib/universalApp";
import { STAGE_ORDER, STAGE_WORD } from "./tokens";
import { BTN, BTN_PRIMARY, CARD, EYEBROW, MUTED, ReadyChip } from "./ui";

const STAGE_HINT: Record<Stage, string> = {
  qualify: "Asked on the call, before anything is sent",
  send: "One link goes to the merchant — nothing to choose",
  sign: "The merchant fills in what is missing, reviews and signs",
  submit: "The file goes to the funder",
  fund: "The funder is ready to pay out",
};

function StageCard({ n, s, onFocusField, children }: { n: number; s: StageStatus; onFocusField: (key: string) => void; children?: ReactNode }) {
  return (
    <div className={`min-w-0 rounded-xl border p-3 ${s.ready ? "border-emerald-300 dark:border-emerald-700" : "border-gray-200 dark:border-gray-700"} bg-white dark:bg-gray-800`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-gray-900 dark:text-white">
          {n}. {STAGE_WORD[s.stage]}
        </p>
        <ReadyChip ready={s.ready} overridden={s.overridden} />
      </div>
      <p className={MUTED}>{STAGE_HINT[s.stage]}</p>

      {children}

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
          <summary className={`cursor-pointer ${EYEBROW}`}>Go to a missing answer · {s.missingFields.length}</summary>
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
        <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">Nothing missing for this step.</p>
      )}
    </div>
  );
}

export function StageTracker({
  statuses,
  months,
  monthsRequired,
  gapLine,
  onFocusField,
  onOpenMerchant,
  sendSlot,
  signSlot,
}: {
  statuses: StageStatus[];
  /** null = not counted on this screen (the live application reads it from the server's own step). */
  months: number | null;
  monthsRequired: number;
  /** "The merchant will be asked 11 questions, then sign" — worked out from the answers. */
  gapLine: string;
  onFocusField: (key: string) => void;
  /** Opens the merchant's page at a screen: 0 questions, 1 review, 2 the document. Preview only. */
  onOpenMerchant?: (screen: 0 | 1 | 2) => void;
  /** The live application's own Send and Sign controls. Given → they replace the preview's simulated ones. */
  sendSlot?: ReactNode;
  signSlot?: ReactNode;
}) {
  const ordered = STAGE_ORDER.map((st) => statuses.find((s) => s.stage === st)).filter((s): s is StageStatus => !!s);

  return (
    <section className={`${CARD} bg-gray-50 dark:bg-gray-900/40`}>
      <p className={EYEBROW}>Where this file stands · five steps</p>
      <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
        {ordered.map((s, i) => (
          <StageCard key={s.stage} n={i + 1} s={s} onFocusField={onFocusField}>
            {s.stage === "send" && sendSlot}
            {s.stage === "sign" && signSlot}
            {s.stage === "send" && !sendSlot && (
              <div className="mt-2">
                <p className="text-sm font-bold text-gray-900 dark:text-white">{gapLine}.</p>
                <p className={MUTED}>
                  Blank, partly filled and fully filled are the same link — only the number of questions left changes.
                </p>
                <button type="button" className={`mt-2 w-full ${BTN_PRIMARY}`} disabled={!s.ready} onClick={() => onOpenMerchant?.(0)}>
                  Send application
                </button>
                <p className={`mt-1 ${MUTED}`}>Preview: this sends nothing. It opens the page the merchant would get.</p>
              </div>
            )}
            {s.stage === "sign" && !signSlot && (
              <div className="mt-2">
                <p className="text-xs text-gray-800 dark:text-gray-200">
                  The signed application carries the tax ID, the owner's details and the broker disclosure.
                </p>
                <button type="button" className={`mt-2 w-full ${BTN}`} onClick={() => onOpenMerchant?.(2)}>
                  See the document to be signed
                </button>
              </div>
            )}
            {s.stage === "submit" && months !== null && (
              <p className="mt-2 text-sm text-gray-900 dark:text-gray-100">
                <strong>{months}</strong> of <strong>{monthsRequired}</strong> months of bank statements on file
              </p>
            )}
            {s.stage === "fund" && <p className="mt-2 text-xs text-gray-800 dark:text-gray-200">Bank details are asked here and never hold up steps 1 to 4.</p>}
          </StageCard>
        ))}
      </div>
    </section>
  );
}
