// The application form itself — every field comes from fieldsFor(product). Staff
// view groups by section, tags each field with the stage that first needs it and
// prints live flags directly under the field they are about. Merchant view shows
// only the merchantFacing fields, with no flags and no stage tags.
import type { Answers, FieldDef, FieldGroup, Flag, Stage } from "@/lib/universalApp";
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

const isBlank = (v: Value) => v === undefined || v === null || v === "";

function FieldControl({ f, value, onChange }: { f: FieldDef; value: Value; onChange: (v: Value) => void }) {
  const id = fieldDomId(f.key);
  const text = isBlank(value) ? "" : String(value);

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
          Yes
        </button>
        <button type="button" className={cls(value === false)} aria-pressed={value === false} onClick={() => pick(false)}>
          No
        </button>
      </div>
    );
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
function InlineFlag({ flag, funderLabel }: { flag: Flag; funderLabel: string }) {
  return (
    <div className={`mt-1 rounded-lg border px-2.5 py-1.5 text-xs ${LEVEL_CLS[flag.level]}`}>
      <p className="font-semibold">
        <LevelChip level={flag.level} /> <span className="ml-1">{flag.message}</span>
      </p>
      <p className="mt-0.5 opacity-90">
        <span className="font-semibold">{funderLabel}'s rule:</span> {flag.basis}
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
}: {
  fields: FieldDef[];
  answers: Answers;
  flagsByField: Map<string, Flag[]>;
  funderLabels: Record<string, string>;
  /** Fields the definition marks optional but the SELECTED funder needs — key → the stage that needs it. */
  funderStage: Map<string, Stage>;
  funderLabel: string;
  onChange: (key: string, v: Value) => void;
}) {
  // Sections appear in the order the definition first mentions them.
  const groups: FieldGroup[] = [];
  for (const f of fields) if (!groups.includes(f.group)) groups.push(f.group);

  return (
    <div className="space-y-4">
      {groups.map((g) => {
        const inGroup = fields.filter((f) => f.group === g);
        return (
          <section key={g} className={CARD}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className={H2}>{GROUP_LABEL[g] ?? g}</h2>
              <span className={MUTED}>{inGroup.length} fields</span>
            </div>
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              {inGroup.map((f) => {
                const flags = flagsByField.get(f.key) ?? [];
                return (
                  <div key={f.key} className={flags.length > 0 ? "sm:col-span-2" : ""}>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label htmlFor={fieldDomId(f.key)} className="text-sm font-medium text-gray-800 dark:text-gray-200">
                        {f.label}
                      </label>
                      {f.requiredAt === null && funderStage.has(f.key) ? (
                        <StageBadge stage={funderStage.get(f.key) ?? null} funderOnly={funderLabel} />
                      ) : (
                        <StageBadge stage={f.requiredAt} />
                      )}
                    </div>
                    <FieldControl f={f} value={answers[f.key]} onChange={(v) => onChange(f.key, v)} />
                    {f.help && <p className={`mt-1 ${MUTED}`}>{f.help}</p>}
                    {flags.map((fl) => (
                      <InlineFlag key={fl.id} flag={fl} funderLabel={funderLabels[fl.funder] ?? fl.funder} />
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** The short landing-page form: merchantFacing fields only, no flags, no sheet. */
export function MerchantForm({
  fields,
  answers,
  productLabel,
  onChange,
}: {
  fields: FieldDef[];
  answers: Answers;
  productLabel: string;
  onChange: (key: string, v: Value) => void;
}) {
  const shown = fields.filter((f) => f.merchantFacing);
  return (
    <div className="mx-auto w-full max-w-xl">
      <section className={CARD}>
        <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">What the merchant sees</p>
        <h2 className="mt-1 text-xl font-bold text-gray-900 dark:text-white">Tell us about your business</h2>
        <p className={`mt-1 ${MUTED}`}>
          {productLabel} · <strong>{shown.length} questions</strong> · this short form is what will later be mirrored as the GoHighLevel form
        </p>
        {shown.length === 0 ? (
          <p className="mt-4 text-sm text-gray-700 dark:text-gray-300">The definition marks no field as merchant-facing for this product.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {shown.map((f) => (
              <div key={f.key}>
                <label htmlFor={fieldDomId(f.key)} className="mb-1 block text-sm font-medium text-gray-800 dark:text-gray-200">
                  {f.label}
                </label>
                <FieldControl f={f} value={answers[f.key]} onChange={(v) => onChange(f.key, v)} />
              </div>
            ))}
          </div>
        )}
        <button type="button" disabled className="mt-5 w-full cursor-not-allowed rounded-lg bg-ocean-blue px-4 py-2.5 text-sm font-bold text-white opacity-60">
          Continue (does nothing in preview)
        </button>
      </section>
    </div>
  );
}
