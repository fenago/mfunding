// The staff form — every field comes from fieldsFor(product). The qualifying
// questions come first ("ask on the call"); the rest is grouped by section. Each
// field is tagged with where it is needed and prints its live flags directly under
// it. The merchant's own page is MerchantView.tsx.
//
// An SSN is never drawn on screen: its box hides what is typed and the readout
// under it shows only •••-••-1234.
import type { ReactNode } from "react";
import { maskSsn, ssnStatus, type Answers, type FieldDef, type FieldGroup, type Flag, type Stage } from "@/lib/universalApp";
import { BittyIndustryPicker, NaicsPicker } from "./IndustryPickers";
import { LEVEL_CLS, fieldDomId } from "./tokens";
import { CARD, H2, INPUT, LevelChip, MUTED, StageBadge } from "./ui";

type Value = Answers[string];

const GROUP_LABEL: Record<FieldGroup, string> = {
  business: "Business",
  owner: "Owner",
  request: "Funding request",
  financials: "Financials",
  bank: "Bank",
  credit: "Credit",
  equipment: "Equipment",
  sba: "SBA",
  disclosure: "Disclosures",
};

const NAICS_KEYS = new Set(["naics_code", "naics_title"]);

const isBlank = (v: Value) => v === undefined || v === null || v === "";

const isSsn = (key: string) => key.endsWith("_ssn");

/** What is on file for an SSN, in words — never the number itself. */
export function SsnReadout({ value }: { value: Value }) {
  const status = ssnStatus(value);
  const typed = !isBlank(value);
  return (
    <p className={`mt-1 ${MUTED}`}>
      {status === "full" && <>On file: <strong>{maskSsn(value)}</strong> · all nine digits</>}
      {status === "last4" && <>On file: <strong>{maskSsn(value)}</strong> · last four only — the full number is still needed</>}
      {status === "missing" && (typed ? "Not a usable number yet — nine digits, or at least the last four." : "Nothing on file.")}
    </p>
  );
}

/** `hint` = the merchant's industry in their own words, to start the Bitty search from. */
export function FieldControl({ f, value, onChange, hint }: { f: FieldDef; value: Value; onChange: (v: Value) => void; hint?: string }) {
  const id = fieldDomId(f.key);
  const text = isBlank(value) ? "" : String(value);

  if (isSsn(f.key)) {
    return (
      <>
        <input
          id={id}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          className={INPUT}
          placeholder="Nine digits, or the last four"
          value={text}
          onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
        />
        <SsnReadout value={value} />
      </>
    );
  }

  if (f.input === "yesno") {
    const pick = (b: boolean) => onChange(value === b ? undefined : b);
    const cls = (on: boolean) =>
      `rounded-lg border px-4 py-1.5 text-sm font-semibold ${
        on
          ? "border-ocean-blue bg-ocean-blue text-white"
          : "border-gray-300 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-700"
      }`;
    return (
      <div className="flex gap-2" role="group" aria-label={f.label}>
        <button id={id} type="button" className={cls(value === true)} aria-pressed={value === true} onClick={() => pick(true)}>
          {f.choices?.yes ?? "Yes"}
        </button>
        <button type="button" className={cls(value === false)} aria-pressed={value === false} onClick={() => pick(false)}>
          {f.choices?.no ?? "No"}
        </button>
      </div>
    );
  }

  if (f.key === "bitty_industry") {
    return <BittyIndustryPicker id={id} value={text} options={f.options ?? []} hint={hint} onChange={onChange} />;
  }

  if (f.input === "select" || (f.input === "state" && f.options && f.options.length > 0)) {
    return (
      <select id={id} className={INPUT} value={text} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}>
        <option value="">Choose…</option>
        {(f.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }

  if (f.input === "number" || f.input === "money" || f.input === "percent") {
    const adorn = f.input === "money" ? "$" : f.input === "percent" ? "%" : null;
    return (
      <div className="relative">
        {adorn === "$" && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500 dark:text-gray-400">$</span>}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          className={`${INPUT} ${adorn === "$" ? "pl-6" : ""} ${adorn === "%" ? "pr-7" : ""}`}
          value={text}
          onChange={(e) => {
            const s = e.target.value;
            const n = Number(s);
            onChange(s === "" || !Number.isFinite(n) ? undefined : n);
          }}
        />
        {adorn === "%" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-500 dark:text-gray-400">%</span>}
      </div>
    );
  }

  const type = f.input === "date" ? "date" : f.input === "email" ? "email" : f.input === "phone" ? "tel" : "text";
  return (
    <input
      id={id}
      type={type}
      className={INPUT}
      maxLength={f.input === "state" ? 2 : undefined}
      placeholder={f.input === "state" ? "FL" : undefined}
      value={text}
      onChange={(e) => {
        const s = f.input === "state" ? e.target.value.toUpperCase() : e.target.value;
        onChange(s === "" ? undefined : s);
      }}
    />
  );
}

/** One flag, printed right under the field it is about. Staff-facing only. */
function InlineFlag({ flag, funderLabel }: { flag: Flag; funderLabel: string | null }) {
  return (
    <div className={`mt-1 rounded-lg border px-2.5 py-1.5 text-xs ${LEVEL_CLS[flag.level]}`}>
      <p className="font-semibold">
        <LevelChip level={flag.level} /> <span className="ml-1">{flag.message}</span>
      </p>
      <p className="mt-0.5 opacity-90">
        <span className="font-semibold">{funderLabel ? `${funderLabel}'s rule:` : flag.fieldKey === "business_state" ? "Where this comes from:" : "Our rule:"}</span> {flag.basis}
      </p>
      {flag.path && (
        <p className="mt-0.5">
          <span className="font-semibold">Would fit:</span> {flag.path}
        </p>
      )}
    </div>
  );
}

export function StaffForm({
  fields,
  answers,
  flagsByField,
  funderLabels,
  funderStage,
  funderLabel,
  onChange,
  renderControl,
}: {
  fields: FieldDef[];
  answers: Answers;
  flagsByField: Map<string, Flag[]>;
  funderLabels: Record<string, string>;
  /** Fields the definition marks optional but the SELECTED funder needs — key → the step that needs it. */
  funderStage: Map<string, Stage>;
  funderLabel: string;
  onChange: (key: string, v: Value) => void;
  /** The live application draws some boxes itself (an SSN it never holds; a save error). undefined → the usual box. */
  renderControl?: (f: FieldDef, value: Value, onChange: (v: Value) => void) => ReactNode | undefined;
}) {
  // The qualifying questions come first, whatever section they belong to.
  const first = fields.filter((f) => f.requiredAt === "qualify" || f.askedAt === "qualify");
  // The NAICS code is found under the Industry box; it never gets a box of its own.
  const rest = fields.filter((f) => !first.includes(f) && !NAICS_KEYS.has(f.key));
  const said = (key: string) => (isBlank(answers[key]) ? "" : String(answers[key]));
  const change = (key: string, v: Value) => {
    onChange(key, v);
    // A code picked for the old words says nothing about the new ones.
    if (key === "industry") for (const k of NAICS_KEYS) if (!isBlank(answers[k])) onChange(k, undefined);
  };
  // Sections appear in the order the definition first mentions them.
  const groups: FieldGroup[] = [];
  for (const f of rest) if (!groups.includes(f.group)) groups.push(f.group);

  // Time-in-business flags are filed under the start date. Until there is a start
  // date, the rep is typing months — so show them under the months box instead. With
  // both filled in they show under both: a number typed here must never look accepted
  // when it is not. A disagreement between the two is filed under the months box.
  const noStartDate = isBlank(answers.business_start_date);
  const flagsFor = (key: string): Flag[] => {
    if (key === "time_in_business_months") {
      const own = flagsByField.get(key) ?? [];
      return noStartDate || !isBlank(answers[key]) ? [...own, ...(flagsByField.get("business_start_date") ?? [])] : own;
    }
    if (key === "business_start_date" && noStartDate) return [];
    return flagsByField.get(key) ?? [];
  };

  const grid = (list: FieldDef[]) => (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      {list.map((f) => {
        const flags = flagsFor(f.key);
        return (
          <div key={f.key} className={flags.length > 0 ? "sm:col-span-2" : ""}>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor={fieldDomId(f.key)} className="text-sm font-medium text-gray-800 dark:text-gray-200">
                {f.label}
              </label>
              {f.requiredAt === null && funderStage.has(f.key) ? (
                <StageBadge stage={funderStage.get(f.key) ?? null} funderOnly={funderLabel} />
              ) : (
                <StageBadge stage={f.requiredAt} askedAt={f.askedAt} />
              )}
            </div>
            {renderControl?.(f, answers[f.key], (v) => change(f.key, v)) ?? <FieldControl f={f} value={answers[f.key]} hint={said("industry")} onChange={(v) => change(f.key, v)} />}
            {f.key === "industry" && (
              <NaicsPicker
                text={said("industry")}
                code={said("naics_code")}
                title={said("naics_title")}
                onPick={(hit) => { onChange("naics_code", hit?.code); onChange("naics_title", hit?.title); }}
              />
            )}
            {f.help && <p className={`mt-1 ${MUTED}`}>{f.help}</p>}
            {flags.map((fl) => (
              <InlineFlag key={fl.id} flag={fl} funderLabel={fl.funder ? (funderLabels[fl.funder] ?? fl.funder) : null} />
            ))}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-4">
      {first.length > 0 && (
        <section className={`${CARD} border-amber-300 dark:border-amber-700`}>
          <div className="mb-3">
            <h2 className={H2}>Ask first — on the call</h2>
            <p className={MUTED}>
              The qualifying numbers, before anything is sent. They decide which application this merchant should get — the flags answer as you type.
            </p>
          </div>
          {grid(first)}
        </section>
      )}
      {groups.map((g) => {
        const inGroup = rest.filter((f) => f.group === g);
        return (
          <section key={g} className={CARD}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className={H2}>{GROUP_LABEL[g] ?? g}</h2>
              <span className={MUTED}>{inGroup.length} fields</span>
            </div>
            {grid(inGroup)}
          </section>
        );
      })}
    </div>
  );
}
