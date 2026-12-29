// What the merchant gets from the ONE link — a click-through simulation in three
// screens:
//   1. A few questions — only the lines of the application we do not have yet
//   2. Review          — the whole application, ours and theirs together
//   3. Sign            — the document itself, with the disclosure to initial
//
// Blank, partly filled and fully filled are the same page: only the number of
// questions on screen 1 changes. No flags, no funder sheet, no staff tags here.
//
// SIMULATION: nothing is sent and nothing is stored beyond the preview's own state.
// "Sign" ticks the signed application as on file in this preview only.
import { useMemo, useState } from "react";
import { TO_BE_COMPLETED, buildSignableDocument, merchantGapsFor, type Answers, type FieldDef, type UProduct } from "@/lib/universalApp";
import { MockDocument } from "./MockDocument";
import { FieldControl } from "./PreviewForm";
import { fieldDomId } from "./tokens";
import { BTN, BTN_PRIMARY, CARD, EYEBROW, MUTED } from "./ui";

type Value = Answers[string];
type Screen = 0 | 1 | 2;
const SCREENS: { n: Screen; label: string }[] = [
  { n: 0, label: "A few questions" },
  { n: 1, label: "Review" },
  { n: 2, label: "Sign" },
];

export function MerchantView({
  product,
  productLabel,
  fields,
  answers,
  signed,
  startAt = 0,
  onChange,
  onSigned,
}: {
  product: UProduct;
  productLabel: string;
  fields: FieldDef[];
  answers: Answers;
  /** The signed application is ticked as on file in the preview. */
  signed: boolean;
  startAt?: Screen;
  onChange: (key: string, v: Value) => void;
  onSigned: (on: boolean) => void;
}) {
  const [screen, setScreen] = useState<Screen>(startAt);
  // The questions are fixed when the page opens — an answer being typed must not
  // make its own box vanish. Re-opening the page re-counts.
  const [askKeys] = useState<string[]>(() => merchantGapsFor(answers, product).map((f) => f.key));
  const asked = askKeys.map((k) => fields.find((f) => f.key === k)).filter((f): f is FieldDef => !!f);

  const gapsNow = useMemo(() => merchantGapsFor(answers, product), [answers, product]);
  const doc = useMemo(() => buildSignableDocument(answers, product), [answers, product]);
  const initialled = answers.broker_disclosure_ack === true;
  const canSign = gapsNow.length === 0 && initialled;
  const firstName = typeof answers.owner_first_name === "string" && answers.owner_first_name.trim() ? answers.owner_first_name.trim() : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-3">
      <section className={CARD}>
        <p className={EYEBROW}>What the merchant sees · one link · simulated</p>
        <p className="mt-1 text-sm text-gray-800 dark:text-gray-200">
          {productLabel} ·{" "}
          <strong>
            {askKeys.length === 0 ? "nothing left to ask — review and sign" : `${askKeys.length} question${askKeys.length === 1 ? "" : "s"}, then review and sign`}
          </strong>
        </p>
        <ol className="mt-3 flex flex-wrap gap-2">
          {SCREENS.map((s) => (
            <li key={s.n}>
              <button type="button" aria-current={screen === s.n ? "step" : undefined} className={screen === s.n ? BTN_PRIMARY : BTN} onClick={() => setScreen(s.n)}>
                {s.n + 1}. {s.label}
              </button>
            </li>
          ))}
        </ol>
      </section>

      {screen === 0 && (
        <section className={CARD}>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">{firstName ? `${firstName}, a few details to finish your application` : "A few details to finish your application"}</h2>
          {asked.length === 0 ? (
            <p className="mt-2 text-sm text-gray-800 dark:text-gray-200">We already have everything we need. Please review your application and sign.</p>
          ) : (
            <>
              <p className={`mt-1 ${MUTED}`}>We have filled in what you already told us. These are the only things still missing.</p>
              <div className="mt-4 space-y-3">
                {asked.map((f) => (
                  <div key={f.key}>
                    <label htmlFor={fieldDomId(f.key)} className="mb-1 block text-sm font-medium text-gray-800 dark:text-gray-200">
                      {f.label}
                    </label>
                    <FieldControl f={f} value={answers[f.key]} onChange={(v) => onChange(f.key, v)} />
                  </div>
                ))}
              </div>
            </>
          )}
          {gapsNow.length > 0 && (
            <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
              {gapsNow.length} still blank. On the real page the merchant could not go on until these are answered — the preview lets you click through.
            </p>
          )}
          <button type="button" className={`mt-4 w-full ${BTN_PRIMARY}`} onClick={() => setScreen(1)}>
            Continue to review
          </button>
        </section>
      )}

      {screen === 1 && (
        <section className={CARD}>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Review your application</h2>
          <p className={`mt-1 ${MUTED}`}>Everything that will be on the application you sign.</p>
          {doc.sections
            .filter((s) => s.id === "request" || s.id === "business" || s.id === "owner")
            .map((s) => (
              <div key={s.id} className="mt-4">
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">{s.title}</h3>
                <dl className="mt-1 divide-y divide-gray-100 dark:divide-gray-700">
                  {s.lines.map((l) => (
                    <div key={l.key} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                      <dt className="text-xs text-gray-600 dark:text-gray-400">{l.label}</dt>
                      <dd className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        {l.value ?? <span className="font-semibold italic text-amber-700 dark:text-amber-300">{l.pending === TO_BE_COMPLETED ? "still to be filled in" : l.pending}</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={BTN} onClick={() => setScreen(0)}>
              Back to the questions
            </button>
            <button type="button" className={`flex-1 ${BTN_PRIMARY}`} onClick={() => setScreen(2)}>
              Looks right — continue to sign
            </button>
          </div>
        </section>
      )}

      {screen === 2 && (
        <>
          <MockDocument doc={doc} initialled={initialled || signed} signed={signed} onInitial={signed ? undefined : (on) => onChange("broker_disclosure_ack", on ? true : undefined)} />
          <section className={CARD}>
            {signed ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">Signed — simulated. In the preview the signed application now counts as on file.</p>
                <button type="button" className={BTN} onClick={() => onSigned(false)}>
                  Undo the simulated signature
                </button>
              </div>
            ) : (
              <>
                <button type="button" className={`w-full ${BTN_PRIMARY}`} disabled={!canSign} onClick={() => onSigned(true)}>
                  Sign (simulated)
                </button>
                <p className={`mt-2 ${MUTED}`}>
                  {canSign
                    ? "Nothing is captured or sent. This only ticks the signed application as on file in the preview."
                    : gapsNow.length > 0
                      ? `${gapsNow.length} line${gapsNow.length === 1 ? "" : "s"} of the application still to be filled in before it can be signed.`
                      : "Initial the broker compensation disclosure above before signing."}
                </p>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
