// CreditProductSections — the credit-product half of the ONE application.
//
// Owner ruling (2026-12-06): "add the missing fields to our application for term
// loans." One mca_applications row, one form, a Product-requested selector at the
// top. MCA stays the core and is UNCHANGED: on product_requested = 'mca' nothing in
// this file renders and no new field is required. The sections below appear only
// for a credit product (term loan / line of credit / equipment financing / SBA /
// asset-backed — the last added 2026-12-06; its only funder is 1 West).
//
// COMPLIANCE: these sections exist only on the credit path, so they may say "loan"
// (they ARE loan products). Nothing here may render on the MCA path — an MCA is a
// purchase of future receivables, never a loan.
//
// SENSITIVE: additional owners carry SSN + DOB. They live on the same
// mca_applications row as owner_ssn and are covered by exactly its RLS — no view,
// RPC or log line may expose them.
//
// This state is kept SEPARATE from the modal's AppForm on purpose: AppForm is a flat
// string map that the modal's hydrate / payload / required-field machinery walks key
// by key. Arrays and objects do not survive that walk, and MCA behaviour must not
// move — so the credit fields round-trip through creditFromRow / creditPayload here.

export const PRODUCT_OPTIONS = [
  { value: "mca", label: "Merchant cash advance (MCA)" },
  { value: "term_loan", label: "Term loan" },
  { value: "line_of_credit", label: "Line of credit" },
  { value: "equipment_financing", label: "Equipment financing" },
  { value: "sba_loan", label: "SBA loan" },
  { value: "asset_backed", label: "Asset-backed loan" },
] as const;
/** = lender_programs.product_type values, verbatim (DB check constraint). */
export type ProductRequested = (typeof PRODUCT_OPTIONS)[number]["value"];

export const DEBT_TYPES = [
  { value: "mca", label: "MCA / advance" },
  { value: "loan", label: "Loan" },
  { value: "loc", label: "Line of credit" },
  { value: "lease", label: "Lease" },
  { value: "other", label: "Other" },
] as const;

export interface AdditionalOwner {
  first: string; last: string; title: string; ownership_pct: string;
  ssn: string; dob: string; email: string; cell: string;
  home_address: string; home_city: string; home_state: string; home_zip: string;
  credit_score: string;
}
export interface DebtRow {
  creditor: string; type: string; original_amount: string; original_date: string; balance: string;
  interest_rate: string; payment: string; frequency: string; maturity: string;
  collateral: string; status: string;
}
export interface Equipment {
  description: string; vendor: string; cost: string; new_or_used: string; private_party_sale: string;
}
export interface PurchaseDetails { what: string; price: string; description: string }

export interface CreditForm {
  product_requested: ProductRequested;
  additional_owners: AdditionalOwner[];
  owner_us_citizen: string;          // "" | "yes" | "no"
  credit_score_self_reported: string;
  prior_defaults: string;            // "" | "yes" | "no"
  prior_defaults_details: string;
  net_income_annual: string;
  debt_schedule: DebtRow[];
  equipment: Equipment;
  purchase_details: PurchaseDetails;
  // Premises + processing (UCS + GoKapital both ask; see migration 20261206c).
  premises_ownership: string;        // "" | "own" | "rent"
  monthly_rent_or_mortgage: string;
  landlord_name: string;
  landlord_contact_name: string;
  landlord_phone: string;
  real_estate_owned: string;         // "" | none | residential | commercial | both
  monthly_card_processing: string;
  // Asset-backed only (migration 20261206d): the asset the borrower says they
  // would pledge, in their words. 1 West publishes no collateral list, so this
  // is a question for 1 West — never a qualification.
  collateral_description: string;
}

const EMPTY_OWNER: AdditionalOwner = {
  first: "", last: "", title: "", ownership_pct: "", ssn: "", dob: "", email: "", cell: "",
  home_address: "", home_city: "", home_state: "", home_zip: "", credit_score: "",
};
const EMPTY_DEBT: DebtRow = {
  creditor: "", type: "", original_amount: "", original_date: "", balance: "", interest_rate: "",
  payment: "", frequency: "", maturity: "", collateral: "", status: "",
};
const EMPTY_EQUIPMENT: Equipment = { description: "", vendor: "", cost: "", new_or_used: "", private_party_sale: "" };
const EMPTY_PURCHASE: PurchaseDetails = { what: "", price: "", description: "" };

export const EMPTY_CREDIT: CreditForm = {
  product_requested: "mca",
  additional_owners: [],
  owner_us_citizen: "",
  credit_score_self_reported: "",
  prior_defaults: "",
  prior_defaults_details: "",
  net_income_annual: "",
  debt_schedule: [],
  equipment: EMPTY_EQUIPMENT,
  purchase_details: EMPTY_PURCHASE,
  premises_ownership: "",
  monthly_rent_or_mortgage: "",
  landlord_name: "",
  landlord_contact_name: "",
  landlord_phone: "",
  real_estate_owned: "",
  monthly_card_processing: "",
  collateral_description: "",
};

export const isCreditProduct = (p: ProductRequested) => p !== "mca";

const isProduct = (v: unknown): v is ProductRequested =>
  PRODUCT_OPTIONS.some((o) => o.value === v);

/** deals.recommended_line (Product Fit engine: micro|wc|bridge|term|asset|gig|relief)
 *  → the product to preselect on a FRESH application. Only 'term' and 'asset' map
 *  to a credit product; every other line is an advance (or VCF), so it stays MCA. */
export function productFromRecommendedLine(line: unknown): ProductRequested {
  return line === "term" ? "term_loan" : line === "asset" ? "asset_backed" : "mca";
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const yn = (v: unknown) => (v === true ? "yes" : v === false ? "no" : "");

function strObj<T extends object>(template: T, raw: unknown): T {
  const src = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out = { ...template } as Record<string, string>;
  for (const k of Object.keys(template)) {
    const v = src[k];
    out[k] = typeof v === "boolean" ? (v ? "yes" : "no") : str(v);
  }
  return out as T;
}
function strArr<T extends object>(template: T, raw: unknown): T[] {
  return Array.isArray(raw) ? raw.map((r) => strObj(template, r)) : [];
}

/** Hydrate from a saved mca_applications row (null-safe; unknown keys ignored). */
export function creditFromRow(row: Record<string, unknown>): CreditForm {
  return {
    product_requested: isProduct(row.product_requested) ? row.product_requested : "mca",
    additional_owners: strArr(EMPTY_OWNER, row.additional_owners),
    owner_us_citizen: yn(row.owner_us_citizen),
    credit_score_self_reported: str(row.credit_score_self_reported),
    prior_defaults: yn(row.prior_defaults),
    prior_defaults_details: str(row.prior_defaults_details),
    net_income_annual: str(row.net_income_annual),
    debt_schedule: strArr(EMPTY_DEBT, row.debt_schedule),
    equipment: strObj(EMPTY_EQUIPMENT, row.equipment),
    purchase_details: strObj(EMPTY_PURCHASE, row.purchase_details),
    premises_ownership: str(row.premises_ownership),
    monthly_rent_or_mortgage: str(row.monthly_rent_or_mortgage),
    landlord_name: str(row.landlord_name),
    landlord_contact_name: str(row.landlord_contact_name),
    landlord_phone: str(row.landlord_phone),
    real_estate_owned: str(row.real_estate_owned),
    monthly_card_processing: str(row.monthly_card_processing),
    collateral_description: str(row.collateral_description),
  };
}

const num = (s: string): number | null => {
  const t = s.replace(/[$,\s]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const boolOf = (s: string): boolean | null => (s === "yes" ? true : s === "no" ? false : null);
const nz = (s: string): string | null => (s.trim() === "" ? null : s.trim());
const allBlank = (o: object) => Object.values(o).every((v) => String(v ?? "").trim() === "");

/** The DB patch for the credit columns. A section left wholly blank is stored as
 *  NULL (not {} / []) so "never asked" stays distinguishable from "asked, none". */
export function creditPayload(c: CreditForm): Record<string, unknown> {
  const owners = c.additional_owners
    .filter((o) => !allBlank(o))
    .map((o) => ({
      first: nz(o.first), last: nz(o.last), title: nz(o.title), ownership_pct: num(o.ownership_pct),
      ssn: nz(o.ssn), dob: nz(o.dob), email: nz(o.email), cell: nz(o.cell),
      home_address: nz(o.home_address), home_city: nz(o.home_city),
      home_state: nz(o.home_state.toUpperCase()), home_zip: nz(o.home_zip),
      credit_score: num(o.credit_score) === null ? null : Math.round(num(o.credit_score) as number),
    }));
  const debts = c.debt_schedule
    .filter((d) => !allBlank(d))
    .map((d) => ({
      creditor: nz(d.creditor), type: nz(d.type), original_amount: num(d.original_amount),
      original_date: nz(d.original_date), balance: num(d.balance), interest_rate: num(d.interest_rate),
      payment: num(d.payment), frequency: nz(d.frequency), maturity: nz(d.maturity),
      collateral: nz(d.collateral), status: nz(d.status),
    }));
  const eq = c.equipment;
  const pd = c.purchase_details;
  const score = num(c.credit_score_self_reported);
  return {
    product_requested: c.product_requested,
    additional_owners: owners.length ? owners : null,
    owner_us_citizen: boolOf(c.owner_us_citizen),
    credit_score_self_reported: score === null ? null : Math.round(score),
    prior_defaults: boolOf(c.prior_defaults),
    prior_defaults_details: c.prior_defaults === "yes" ? nz(c.prior_defaults_details) : null,
    net_income_annual: num(c.net_income_annual),
    debt_schedule: debts.length ? debts : null,
    equipment: allBlank(eq) ? null : {
      description: nz(eq.description), vendor: nz(eq.vendor), cost: num(eq.cost),
      new_or_used: nz(eq.new_or_used), private_party_sale: boolOf(eq.private_party_sale),
    },
    purchase_details: allBlank(pd) ? null : {
      what: nz(pd.what), price: num(pd.price), description: nz(pd.description),
    },
    premises_ownership: nz(c.premises_ownership),
    monthly_rent_or_mortgage: num(c.monthly_rent_or_mortgage),
    landlord_name: nz(c.landlord_name),
    landlord_contact_name: nz(c.landlord_contact_name),
    landlord_phone: nz(c.landlord_phone),
    real_estate_owned: nz(c.real_estate_owned),
    monthly_card_processing: num(c.monthly_card_processing),
    collateral_description: c.product_requested === "asset_backed" ? nz(c.collateral_description) : null,
  };
}

/** Client-side validation the DB would otherwise reject with a raw constraint name. */
export function creditProblems(c: CreditForm): string[] {
  const out: string[] = [];
  const s = num(c.credit_score_self_reported);
  if (c.credit_score_self_reported.trim() !== "" && (s === null || s < 300 || s > 850)) {
    out.push("Credit score must be between 300 and 850.");
  }
  c.additional_owners.forEach((o, i) => {
    const v = num(o.credit_score);
    if (o.credit_score.trim() !== "" && (v === null || v < 300 || v > 850)) {
      out.push(`Owner ${i + 2}'s credit score must be between 300 and 850.`);
    }
  });
  return out;
}

// ── UI ──────────────────────────────────────────────────────────────────────

function Lbl({ children }: { children: React.ReactNode }) {
  return <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">{children}</label>;
}
function SectionHead({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="sm:col-span-2 mt-1 pt-3 border-t border-gray-200 dark:border-gray-700 first:border-t-0 first:pt-0 first:mt-0">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h4>
      {hint && <p className="text-[11px] text-gray-400 mt-0.5">{hint}</p>}
    </div>
  );
}
function YesNo({ value, onChange, cls }: { value: string; onChange: (v: string) => void; cls: string }) {
  return (
    <select className={cls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      <option value="no">No</option>
      <option value="yes">Yes</option>
    </select>
  );
}

/** The selector bar. Rendered by the modal above its tabs. */
export function ProductRequestedSelect({
  value, onChange, disabled,
}: { value: ProductRequested; onChange: (v: ProductRequested) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Product requested</span>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Product requested">
        {PRODUCT_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition-colors disabled:opacity-50 ${
              value === o.value
                ? "border-ocean-blue bg-ocean-blue text-white"
                : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue"
            }`}
          >
            {o.value === "mca" ? "MCA" : o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function CreditProductSections({
  value, onChange, inputCls,
}: {
  value: CreditForm;
  onChange: (next: CreditForm) => void;
  inputCls: string;
}) {
  const p = value.product_requested;
  if (!isCreditProduct(p)) return null;
  const patch = (k: Partial<CreditForm>) => onChange({ ...value, ...k });
  const setOwner = (i: number, k: keyof AdditionalOwner, v: string) =>
    patch({ additional_owners: value.additional_owners.map((o, j) => (j === i ? { ...o, [k]: v } : o)) });
  const setDebt = (i: number, k: keyof DebtRow, v: string) =>
    patch({ debt_schedule: value.debt_schedule.map((d, j) => (j === i ? { ...d, [k]: v } : d)) });
  const isSba = p === "sba_loan";
  const isEquip = p === "equipment_financing";
  const isAsset = p === "asset_backed";
  const productLabel = PRODUCT_OPTIONS.find((o) => o.value === p)?.label ?? "Credit";

  return (
    <div className="grid sm:grid-cols-2 gap-4">
      <SectionHead
        title={`${productLabel} — credit profile`}
        hint="Lenders underwrite the owner's credit and the business's debt load. All optional on save; ask what the lender's application asks."
      />
      <div><Lbl>Owner's credit score (self-reported)</Lbl>
        <input type="number" min={300} max={850} className={inputCls} placeholder="e.g. 680"
          value={value.credit_score_self_reported}
          onChange={(e) => patch({ credit_score_self_reported: e.target.value })} /></div>
      <div><Lbl>Business net income, last full year ($)</Lbl>
        <input type="number" className={inputCls} placeholder="120000"
          value={value.net_income_annual} onChange={(e) => patch({ net_income_annual: e.target.value })} /></div>
      <div><Lbl>Ever defaulted on a loan or advance?</Lbl>
        <YesNo cls={inputCls} value={value.prior_defaults} onChange={(v) => patch({ prior_defaults: v })} /></div>
      {value.prior_defaults === "yes" ? (
        <div><Lbl>Default details</Lbl>
          <input className={inputCls} placeholder="Lender / year / resolved?" value={value.prior_defaults_details}
            onChange={(e) => patch({ prior_defaults_details: e.target.value })} /></div>
      ) : <div className="hidden sm:block" />}
      {isSba && (
        <div><Lbl>Owner is a US citizen?</Lbl>
          <YesNo cls={inputCls} value={value.owner_us_citizen} onChange={(v) => patch({ owner_us_citizen: v })} /></div>
      )}

      {/* ── Premises + processing (UCS and GoKapital both ask) ── */}
      <SectionHead title="Location & card processing" />
      <div><Lbl>Business location</Lbl>
        <select className={inputCls} value={value.premises_ownership} onChange={(e) => patch({ premises_ownership: e.target.value })}>
          <option value="">—</option><option value="rent">Rent</option><option value="own">Own</option>
        </select></div>
      <div><Lbl>Monthly rent / mortgage ($)</Lbl>
        <input type="number" className={inputCls} value={value.monthly_rent_or_mortgage}
          onChange={(e) => patch({ monthly_rent_or_mortgage: e.target.value })} /></div>
      <div><Lbl>Landlord / mortgage company</Lbl>
        <input className={inputCls} value={value.landlord_name} onChange={(e) => patch({ landlord_name: e.target.value })} /></div>
      <div><Lbl>Landlord contact name</Lbl>
        <input className={inputCls} value={value.landlord_contact_name} onChange={(e) => patch({ landlord_contact_name: e.target.value })} /></div>
      <div><Lbl>Landlord phone</Lbl>
        <input className={inputCls} value={value.landlord_phone} onChange={(e) => patch({ landlord_phone: e.target.value })} /></div>
      <div><Lbl>Owner owns real estate?</Lbl>
        <select className={inputCls} value={value.real_estate_owned} onChange={(e) => patch({ real_estate_owned: e.target.value })}>
          <option value="">—</option><option value="none">No</option><option value="residential">Residential</option>
          <option value="commercial">Commercial</option><option value="both">Both</option>
        </select></div>
      <div><Lbl>Monthly card processing ($)</Lbl>
        <input type="number" className={inputCls} value={value.monthly_card_processing}
          onChange={(e) => patch({ monthly_card_processing: e.target.value })} /></div>
      <div className="hidden sm:block" />

      {/* ── Asset-backed: the collateral, as the borrower describes it ── */}
      {isAsset && (
        <>
          <SectionHead
            title="Asset to pledge"
            hint="In the borrower's words. 1 West publishes no list of acceptable collateral — ask 1 West before promising that this asset qualifies."
          />
          <div className="sm:col-span-2"><Lbl>What asset would secure the loan?</Lbl>
            <textarea rows={2} className={inputCls} placeholder="What it is, roughly what it's worth, and whether anything is owed on it"
              value={value.collateral_description}
              onChange={(e) => patch({ collateral_description: e.target.value })} /></div>
        </>
      )}

      {/* ── Equipment ── */}
      {isEquip && (
        <>
          <SectionHead title="Equipment being financed" hint="From the vendor quote or invoice." />
          <div className="sm:col-span-2"><Lbl>Description</Lbl>
            <input className={inputCls} placeholder="2022 Kenworth T680, VIN …" value={value.equipment.description}
              onChange={(e) => patch({ equipment: { ...value.equipment, description: e.target.value } })} /></div>
          <div><Lbl>Vendor / seller</Lbl>
            <input className={inputCls} value={value.equipment.vendor}
              onChange={(e) => patch({ equipment: { ...value.equipment, vendor: e.target.value } })} /></div>
          <div><Lbl>Cost ($)</Lbl>
            <input type="number" className={inputCls} value={value.equipment.cost}
              onChange={(e) => patch({ equipment: { ...value.equipment, cost: e.target.value } })} /></div>
          <div><Lbl>New or used</Lbl>
            <select className={inputCls} value={value.equipment.new_or_used}
              onChange={(e) => patch({ equipment: { ...value.equipment, new_or_used: e.target.value } })}>
              <option value="">—</option><option value="new">New</option><option value="used">Used</option>
            </select></div>
          <div><Lbl>Private-party sale?</Lbl>
            <YesNo cls={inputCls} value={value.equipment.private_party_sale}
              onChange={(v) => patch({ equipment: { ...value.equipment, private_party_sale: v } })} /></div>
        </>
      )}

      {/* ── SBA purchase ── */}
      {isSba && (
        <>
          <SectionHead title="Purchase (if the SBA loan buys something)" hint="Leave blank for working capital / refinance." />
          <div><Lbl>Buying</Lbl>
            <select className={inputCls} value={value.purchase_details.what}
              onChange={(e) => patch({ purchase_details: { ...value.purchase_details, what: e.target.value } })}>
              <option value="">— nothing —</option>
              <option value="business">A business</option>
              <option value="real_estate">Real estate</option>
            </select></div>
          <div><Lbl>Purchase price ($)</Lbl>
            <input type="number" className={inputCls} value={value.purchase_details.price}
              onChange={(e) => patch({ purchase_details: { ...value.purchase_details, price: e.target.value } })} /></div>
          <div className="sm:col-span-2"><Lbl>Description</Lbl>
            <input className={inputCls} value={value.purchase_details.description}
              onChange={(e) => patch({ purchase_details: { ...value.purchase_details, description: e.target.value } })} /></div>
        </>
      )}

      {/* ── Additional owners ── */}
      <SectionHead
        title="Additional owners"
        hint="Lenders typically want every owner of 20% or more. The primary owner is on the Owner tab."
      />
      {value.additional_owners.map((o, i) => (
        <div key={i} className="sm:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3 grid sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Owner {i + 2}</span>
            <button type="button" className="text-[11px] text-red-600 hover:underline"
              onClick={() => patch({ additional_owners: value.additional_owners.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
          <div><Lbl>First name</Lbl><input className={inputCls} value={o.first} onChange={(e) => setOwner(i, "first", e.target.value)} /></div>
          <div><Lbl>Last name</Lbl><input className={inputCls} value={o.last} onChange={(e) => setOwner(i, "last", e.target.value)} /></div>
          <div><Lbl>Title</Lbl><input className={inputCls} value={o.title} onChange={(e) => setOwner(i, "title", e.target.value)} /></div>
          <div><Lbl>Ownership %</Lbl><input type="number" className={inputCls} value={o.ownership_pct} onChange={(e) => setOwner(i, "ownership_pct", e.target.value)} /></div>
          <div><Lbl>SSN</Lbl><input className={inputCls} placeholder="•••-••-••••" autoComplete="off" value={o.ssn} onChange={(e) => setOwner(i, "ssn", e.target.value)} /></div>
          <div><Lbl>Date of birth</Lbl><input type="date" className={inputCls} value={o.dob} onChange={(e) => setOwner(i, "dob", e.target.value)} /></div>
          <div><Lbl>Email</Lbl><input type="email" className={inputCls} value={o.email} onChange={(e) => setOwner(i, "email", e.target.value)} /></div>
          <div><Lbl>Cell phone</Lbl><input className={inputCls} value={o.cell} onChange={(e) => setOwner(i, "cell", e.target.value)} /></div>
          <div><Lbl>Credit score (self-reported)</Lbl><input type="number" min={300} max={850} className={inputCls} value={o.credit_score} onChange={(e) => setOwner(i, "credit_score", e.target.value)} /></div>
          <div className="hidden sm:block" />
          <div className="sm:col-span-2"><Lbl>Home address</Lbl><input className={inputCls} value={o.home_address} onChange={(e) => setOwner(i, "home_address", e.target.value)} /></div>
          <div><Lbl>City</Lbl><input className={inputCls} value={o.home_city} onChange={(e) => setOwner(i, "home_city", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Lbl>State</Lbl><input className={inputCls} maxLength={2} value={o.home_state} onChange={(e) => setOwner(i, "home_state", e.target.value.toUpperCase())} /></div>
            <div><Lbl>ZIP</Lbl><input className={inputCls} value={o.home_zip} onChange={(e) => setOwner(i, "home_zip", e.target.value)} /></div>
          </div>
        </div>
      ))}
      <div className="sm:col-span-2">
        <button type="button"
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-ocean-blue text-ocean-blue hover:bg-ocean-blue/5"
          onClick={() => patch({ additional_owners: [...value.additional_owners, { ...EMPTY_OWNER }] })}>
          + Add owner
        </button>
      </div>

      {/* ── Debt schedule ── */}
      <SectionHead
        title="Business debt schedule"
        hint="Every open advance, loan, line and lease. Lenders use it to size the payment the business can carry."
      />
      {value.debt_schedule.map((d, i) => (
        <div key={i} className="sm:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3 grid sm:grid-cols-4 gap-3">
          <div className="sm:col-span-2"><Lbl>Creditor</Lbl><input className={inputCls} value={d.creditor} onChange={(e) => setDebt(i, "creditor", e.target.value)} /></div>
          <div><Lbl>Type</Lbl>
            <select className={inputCls} value={d.type} onChange={(e) => setDebt(i, "type", e.target.value)}>
              <option value="">—</option>
              {DEBT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select></div>
          <div className="flex items-end justify-end">
            <button type="button" className="text-[11px] text-red-600 hover:underline pb-2"
              onClick={() => patch({ debt_schedule: value.debt_schedule.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
          <div><Lbl>Original ($)</Lbl><input type="number" className={inputCls} value={d.original_amount} onChange={(e) => setDebt(i, "original_amount", e.target.value)} /></div>
          <div><Lbl>Original date</Lbl><input type="date" className={inputCls} value={d.original_date} onChange={(e) => setDebt(i, "original_date", e.target.value)} /></div>
          <div><Lbl>Interest rate (%)</Lbl><input type="number" className={inputCls} value={d.interest_rate} onChange={(e) => setDebt(i, "interest_rate", e.target.value)} /></div>
          <div><Lbl>Balance ($)</Lbl><input type="number" className={inputCls} value={d.balance} onChange={(e) => setDebt(i, "balance", e.target.value)} /></div>
          <div><Lbl>Payment ($)</Lbl><input type="number" className={inputCls} value={d.payment} onChange={(e) => setDebt(i, "payment", e.target.value)} /></div>
          <div><Lbl>Frequency</Lbl>
            <select className={inputCls} value={d.frequency} onChange={(e) => setDebt(i, "frequency", e.target.value)}>
              <option value="">—</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
              <option value="biweekly">Bi-weekly</option><option value="monthly">Monthly</option>
            </select></div>
          <div><Lbl>Maturity</Lbl><input type="date" className={inputCls} value={d.maturity} onChange={(e) => setDebt(i, "maturity", e.target.value)} /></div>
          <div><Lbl>Collateral</Lbl><input className={inputCls} value={d.collateral} onChange={(e) => setDebt(i, "collateral", e.target.value)} /></div>
          <div><Lbl>Standing</Lbl>
            <select className={inputCls} value={d.status} onChange={(e) => setDebt(i, "status", e.target.value)}>
              <option value="">—</option><option value="current">Current</option><option value="delinquent">Delinquent</option>
            </select></div>
        </div>
      ))}
      <div className="sm:col-span-2">
        <button type="button"
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-ocean-blue text-ocean-blue hover:bg-ocean-blue/5"
          onClick={() => patch({ debt_schedule: [...value.debt_schedule, { ...EMPTY_DEBT }] })}>
          + Add debt
        </button>
      </div>
    </div>
  );
}
